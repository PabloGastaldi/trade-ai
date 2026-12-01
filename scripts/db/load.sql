-- ============================================================
-- Loads reference data into an already-migrated database.
--
-- Run from the REPO ROOT (paths are relative; \copy reads on the client):
--   npm run db:build-seeds         # writes build/db/*.csv (needs DATA_DIR)
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/db/load.sql
--
-- Use the Supabase *direct* connection string (port 5432, role postgres).
-- Idempotent: can be re-run any time. Everything runs in one transaction.
--
-- Not touched on purpose: acuerdos_importacion (empty in the MVP; if you load it
-- later it survives re-runs of this script) and productos_regimen (no source data).
-- ncm / aranceles_importacion are UPSERTED (not truncated) for that reason: the
-- acuerdos FK would otherwise cascade-delete preference data.
-- ============================================================

\set ON_ERROR_STOP on
\timing off

BEGIN;

-- 1. Countries (hand-authored seed) ------------------------------------------
\i supabase/seed/country_codes.sql

-- 2. NCM + tariffs: stage, upsert, remove codes no longer in the source --------
CREATE TEMP TABLE stg_ncm (LIKE public.ncm INCLUDING DEFAULTS) ON COMMIT DROP;
\copy stg_ncm (codigo_ncm, seccion, capitulo, partida, descripcion) FROM 'build/db/ncm.csv' WITH (FORMAT csv, HEADER true)

INSERT INTO public.ncm AS n (codigo_ncm, seccion, capitulo, partida, descripcion)
SELECT codigo_ncm, seccion, capitulo, partida, descripcion FROM stg_ncm
ON CONFLICT (codigo_ncm) DO UPDATE
  SET seccion = EXCLUDED.seccion, capitulo = EXCLUDED.capitulo,
      partida = EXCLUDED.partida, descripcion = EXCLUDED.descripcion;

DELETE FROM public.ncm WHERE codigo_ncm NOT IN (SELECT codigo_ncm FROM stg_ncm);

CREATE TEMP TABLE stg_aranceles (LIKE public.aranceles_importacion INCLUDING DEFAULTS) ON COMMIT DROP;
\copy stg_aranceles (codigo_ncm, aec, die, dii, te, iva, iva_ad, gan, iibb) FROM 'build/db/aranceles_importacion.csv' WITH (FORMAT csv, HEADER true)

INSERT INTO public.aranceles_importacion (codigo_ncm, aec, die, dii, te, iva, iva_ad, gan, iibb)
SELECT codigo_ncm, aec, die, dii, te, iva, iva_ad, gan, iibb FROM stg_aranceles
ON CONFLICT (codigo_ncm) DO UPDATE
  SET aec = EXCLUDED.aec, die = EXCLUDED.die, dii = EXCLUDED.dii, te = EXCLUDED.te,
      iva = EXCLUDED.iva, iva_ad = EXCLUDED.iva_ad, gan = EXCLUDED.gan, iibb = EXCLUDED.iibb;

-- 3. Operational tables (small, replaced wholesale) ----------------------------
TRUNCATE public.documentos_requeridos, public.regimen_intervenciones,
         public.restricciones_regimenes RESTART IDENTITY;

\copy public.documentos_requeridos (tipo_operacion, regimen, documento_nombre, documento_categoria, organismo_emisor, condicion, ncm_patron, pais_patron, base_legal, notas, sort_order) FROM 'build/db/documentos_requeridos.csv' WITH (FORMAT csv, HEADER true)
\copy public.regimen_intervenciones (operacion, regimen, organismo, estado, categoria_producto, ncm_patron, base_legal, notas) FROM 'build/db/regimen_intervenciones.csv' WITH (FORMAT csv, HEADER true)
\copy public.restricciones_regimenes (regimen, restriccion, valor, base_legal, notas) FROM 'build/db/restricciones_regimenes.csv' WITH (FORMAT csv, HEADER true)

-- 4. NTM tables ----------------------------------------------------------------
TRUNCATE public.ntm_measures, public.ntm_measures_affecting_argentina,
         public.ntm_measures_applied_by_argentina RESTART IDENTITY;

\copy public.ntm_measures (year, reporter, reporter_iso_n, partner, partner_iso_n, hs_code, ntm_all, ntm_non_h, ntm_h, ntm_full_coverage, ntm_partial_coverage, ntm_code) FROM 'build/db/ntm_measures.csv' WITH (FORMAT csv, HEADER true)
\copy public.ntm_measures_affecting_argentina (year, hs_code, ntm_code, tipo_medida, cobertura, pais_que_aplica) FROM 'build/db/ntm_measures_affecting_argentina.csv' WITH (FORMAT csv, HEADER true)
\copy public.ntm_measures_applied_by_argentina (year, hs_code, ntm_code, tipo_medida, cobertura, pais_afectado) FROM 'build/db/ntm_measures_applied_by_argentina.csv' WITH (FORMAT csv, HEADER true)

-- 5. Hand-authored seeds ---------------------------------------------------------
\i supabase/seed/acuerdos_generales.sql

COMMIT;

-- 6. Planner statistics ----------------------------------------------------------
ANALYZE public.country_codes;
ANALYZE public.ncm;
ANALYZE public.aranceles_importacion;
ANALYZE public.documentos_requeridos;
ANALYZE public.regimen_intervenciones;
ANALYZE public.restricciones_regimenes;
ANALYZE public.acuerdos_generales;
ANALYZE public.ntm_measures;
ANALYZE public.ntm_measures_affecting_argentina;
ANALYZE public.ntm_measures_applied_by_argentina;

\echo 'Load finished. Row counts:'
SELECT 'country_codes' AS tabla, count(*) FROM public.country_codes
UNION ALL SELECT 'ncm', count(*) FROM public.ncm
UNION ALL SELECT 'aranceles_importacion', count(*) FROM public.aranceles_importacion
UNION ALL SELECT 'documentos_requeridos', count(*) FROM public.documentos_requeridos
UNION ALL SELECT 'regimen_intervenciones', count(*) FROM public.regimen_intervenciones
UNION ALL SELECT 'restricciones_regimenes', count(*) FROM public.restricciones_regimenes
UNION ALL SELECT 'acuerdos_generales', count(*) FROM public.acuerdos_generales
UNION ALL SELECT 'ntm_measures', count(*) FROM public.ntm_measures
UNION ALL SELECT 'ntm_measures_affecting_argentina', count(*) FROM public.ntm_measures_affecting_argentina
UNION ALL SELECT 'ntm_measures_applied_by_argentina', count(*) FROM public.ntm_measures_applied_by_argentina
ORDER BY 1;
