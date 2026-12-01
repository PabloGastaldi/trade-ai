-- acuerdos_generales seed: full-coverage trade agreements (apply to EVERY product).
--
-- RECONSTRUCTED, not restored: the original table (4 rows) was lost with the deleted
-- project. The only trace is the data-ingestion notes in git history (commit 120c0ba):
--   "ACE-35 Chile: cobertura total" and
--   "MERCOSUR Brasil/Uruguay/Paraguay: cobertura total"
-- which is 4 rows. The exact original `tipo`/`notas` wording is unknown; the values
-- below are explicit assumptions (tipo = 'importacion': it is what the app uses this
-- table for; notas empty so the app generates its default text).
--
-- IMPACT: /api/simulador treats ANY row matching the origin country as "arancel 0%".
-- Remove a row here if you do not want that to apply.
-- Idempotent (UNIQUE (acuerdo_id, pais)).

INSERT INTO public.acuerdos_generales (acuerdo_id, pais, tipo, cobertura, notas) VALUES
  ('ACE-35',   'Chile',    'importacion', 'total', NULL),
  ('MERCOSUR', 'Brasil',   'importacion', 'total', NULL),
  ('MERCOSUR', 'Uruguay',  'importacion', 'total', NULL),
  ('MERCOSUR', 'Paraguay', 'importacion', 'total', NULL)
ON CONFLICT (acuerdo_id, pais) DO UPDATE
  SET tipo = EXCLUDED.tipo, cobertura = EXCLUDED.cobertura, notas = EXCLUDED.notas;
